import { isHappierCloudHomeOrigin } from '@happier-dev/cli-common/happierCloud';
import { isPrivateHttpHomeApplicationUrl } from '@happier-dev/protocol/auth/homeApplicationOriginV1';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { getOrganizationPolicySignInMethodPreference } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import type { HomeAuthenticationAction } from '@/auth/capabilities/authMethodCapabilities';
import type { HomeCertificateSignInSource } from '@/auth/flows/homeCertificateSignIn';
import { HomeAuthenticationFlow } from '@/components/account/auth/HomeAuthenticationFlow';
import { homeSignInMethodTitle } from '@/components/account/auth/homeAuthenticationActionPresentation';
import { useHomeAuthenticationCertificate } from '@/components/account/auth/useHomeAuthenticationCertificate';
import { useHomeEntryCertificateProblem } from '@/components/navigation/connectionStatus/useHomeCertificateProblem';
import { useExactSavedHomeAuthenticationCatalog } from '@/components/account/auth/useExactSavedHomeAuthenticationCatalog';
import { StepFieldHelp } from '@/components/onboarding/unauthShell/StepFormParts';
import { resolveHomeConnectionAddress } from '@/sync/domains/server/homeAddressSelection';
import { HomeContextLine } from '@/components/onboarding/ui/ActiveRelaySummary';
import { composeWelcomeEntryModel, type WelcomeAuthenticationMethod } from '@/components/onboarding/preAuth/composeWelcomeEntryModel';
import { WelcomeEntryView } from '@/components/onboarding/preAuth/WelcomeEntryView';
import type { WelcomeActionAdmission } from '@/components/onboarding/preAuth/WelcomeActionList';
import { projectWelcomeEntryViewModel } from '@/components/onboarding/preAuth/welcomeEntryViewModel';
import { resolveHomeDisplayAddress, resolveHomeDisplayLabel } from '@/components/settings/server/homeDisplayName';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { readOrganizationPolicy } from '@/sync/domains/organizationPolicy/organizationPolicy';
import { useHasCompletedAuthOnce, useLastSignInMethod } from '@/sync/domains/state/onboardingUiState';
import { isServerProfilePersonalHomeBootstrapCompleted, type ServerProfile } from '@/sync/domains/server/serverProfiles';
import { t } from '@/text';
import { useViewportClass } from '@/utils/platform/useViewportClass';
import { JourneyPanePresentationContext, PaneHeader, type JourneyPanePrimary } from './journeyPaneKit';

const NO_RETURNING_GREETING = { title: '', subtitle: '' };

/**
 * Path (c), second step: the Home answered and is saved on this device. It shows that Home's own
 * welcome — the one welcome decider (`composeWelcomeEntryModel`) and view (`WelcomeEntryView`) over
 * the methods read from that exact Home (`useExactSavedHomeAuthenticationCatalog`), never from the Home
 * in focus. A chosen way opens in the Home sign-in owner (`HomeAuthenticationFlow`).
 */
export function HomeSignInPane(props: Readonly<{
    profile: ServerProfile;
    onBack: () => void;
    /** Signed in; in the Add a Home sheet with the name of the way used ("Recovery key"). */
    onDone: (signedInWith?: string) => void;
    /** `host`: the hosting page's back control returns to the previous pane, so the pane draws none. */
    backControl?: 'pane' | 'host';
    /** `host`: Back inside this pane while a chosen way or the list of ways is open; null when Back leaves the pane. */
    onHostBackChange?: (back: (() => void) | null) => void;
    /** The Add a Home sheet's footer: the chosen way's primary and its quiet line (lab home-signin-1204). */
    onPrimaryChange?: (primary: JourneyPanePrimary | null) => void;
}>) {
    const { theme } = useUnistyles();
    const { profile } = props;
    const catalog = useExactSavedHomeAuthenticationCatalog(profile);
    const label = resolveHomeDisplayLabel(profile, profile.id);
    const address = resolveHomeDisplayAddress(profile);
    const transportNotice = isPrivateHttpHomeApplicationUrl(resolveHomeConnectionAddress(profile))
        ? <StepFieldHelp>{t('errors.privateHomeHttpNotice')}</StepFieldHelp> : null;
    const paneBack = props.backControl !== 'host';
    // In the Add a Home sheet the head says "Sign in" for this Home; the view draws no greeting of its own.
    const inSheet = React.useContext(JourneyPanePresentationContext) === 'sheet';
    const compact = useViewportClass() === 'compact';
    const returning = useHasCompletedAuthOnce();
    const lastSignInMethodId = useLastSignInMethod();
    const [chosen, setChosen] = React.useState<(HomeAuthenticationAction & Readonly<{
        certificateSource?: HomeCertificateSignInSource;
        emailProvision?: WelcomeAuthenticationMethod;
    }>) | null>(null);
    // "I already use Happier" opens the same Home's ways in (the welcome's restore context), not a second list.
    const [showWays, setShowWays] = React.useState(false);
    const target = React.useMemo(() => ({ kind: 'saved_profile' as const, profileRef: profile.id }), [profile.id]);
    const isPersonalHome = isServerProfilePersonalHomeBootstrapCompleted(profile);
    const serverAvailability = catalog.state === 'ready' ? 'ready' as const
        : catalog.state === 'loading' ? 'loading' as const
            : catalog.incompatible ? 'incompatible' as const : 'unavailable' as const;
    // The sheet lists the Home's ways in as choice rows (lab home-signin-1204 layout A); the page keeps its doors.
    const waysList = inSheet && props.onPrimaryChange !== undefined;
    const model = composeWelcomeEntryModel({
        target: { kind: 'explicit_home', home: target, label },
        homeMethods: catalog.actions.map(({ method, action, execution }) => ({
            method, action, execution, authority: { purpose: 'home' as const, target }, intendedHome: target,
        })),
        preferredSignInMethods: {
            home: getOrganizationPolicySignInMethodPreference(readOrganizationPolicy(), 'home', profile.canonicalServerUrl ?? profile.serverUrl),
        },
        catalogFirstLoad: catalog.state === 'loading',
        ...(profile.serverIdentityId ? { observedHomeServerIdentityId: profile.serverIdentityId } : {}),
        homePairingAvailable: true,
        context: { kind: waysList ? 'ways' : showWays ? 'restore' : 'home' },
        // This step is one Home's own welcome: choosing another Home or service is the previous step. A pairing link
        // is pasted on the sheet's Where step, so its ways list offers none (owner 2026-12-04).
        allowedNavigation: { changeHome: false, selectService: false, scanOrPasteHome: !waysList, createPersonalHome: false },
        serviceCatalogState: { kind: 'not_offered' },
        userHistory: returning ? 'returning' : 'first_time',
        placement: { hasHome: true, canConnectDirectly: false, platform: compact ? 'phone' : 'computer', canScanQr: false, canShowQr: false },
        lastSignInMethodId,
    });
    const homeCertificate = useHomeAuthenticationCertificate(target, chosen === null && model.actions.some(({ action }) => (
        action.kind === 'authenticate' && action.request.execution.kind === 'mtls'
    )), catalog);
    const homeCertificateProblem = useHomeEntryCertificateProblem(profile, catalog.certificateFailure, catalog.retry);
    const viewModel = projectWelcomeEntryViewModel(model, {
        options: {
            homeLabel: label,
            serverAvailability,
            showAuthActions: true,
            authenticationActions: catalog.actions,
            ...(isPersonalHome ? { isPersonalHome: true as const } : {}),
            retentionDisclosure: undefined,
            authEntryUnavailable: false,
            authEntryRefusal: catalog.refusal,
            certificateFailure: catalog.certificateFailure,
            verifiedServerFeatures: catalog.verifiedServerFeatures,
        },
        place: { address, label: label === address ? undefined : label },
        showGreeting: !inSheet,
        terminalWaiting: false,
        returningGreeting: NO_RETURNING_GREETING,
        hasHome: true,
        isHappierCloud: isHappierCloudHomeOrigin(profile.serverUrl),
        serviceName: null,
        homeCertificate,
        homeCertificateProblem,
        canRetryService: false,
        canChooseService: false,
    });
    const [pendingActionId, setPendingActionId] = React.useState<string | null>(null);
    const admission = React.useMemo<WelcomeActionAdmission>(() => ({
        pendingActionId,
        run: async (actionId, action) => {
            setPendingActionId(actionId);
            try { await action(); } finally { setPendingActionId(null); }
        },
    }), [pendingActionId]);
    const keyAction = catalog.actions.find((candidate) => candidate.execution.kind === 'key_entry');
    const wayOpen = chosen !== null;
    const innerBack = React.useMemo(() => wayOpen ? () => setChosen(null) : showWays ? () => setShowWays(false) : null, [showWays, wayOpen]);
    const leave = innerBack ?? props.onBack;
    const { onHostBackChange } = props;
    React.useEffect(() => {
        if (!innerBack) return;
        onHostBackChange?.(innerBack);
        return () => onHostBackChange?.(null);
    }, [innerBack, onHostBackChange]);
    const catalogActionAt = (index: number): NonNullable<typeof chosen> | undefined => {
        const action = model.actions[index]?.action;
        if (action?.kind !== 'authenticate') return undefined;
        const request = action.request;
        const match = catalog.actions.find((candidate) => candidate.method.id === request.method.id
            && candidate.action.id === request.action.id && candidate.action.mode === request.action.mode);
        return match && (action.emailProvision ? { ...match, emailProvision: action.emailProvision } : match);
    };
    const choose = (index: number, certificateSource?: HomeCertificateSignInSource) => {
        const action = model.actions[index]?.action;
        if (action?.kind === 'scan_or_paste_home') {
            setShowWays(true);
            return;
        }
        const match = catalogActionAt(index);
        if (match) setChosen(match.execution.kind === 'mtls' && certificateSource
            ? { ...match, certificateSource }
            : match);
    };

    // The ways list: the chosen row (the model's first until the person picks another) holds its way in its own
    // owner (`HomeAuthenticationFlow`), whose form or run is the sheet's primary.
    const [chosenWayId, setChosenWayId] = React.useState<string | null>(null);
    const ways = viewModel.ways ?? [];
    const way = ways.find(({ id }) => id === chosenWayId) ?? ways[0];
    const wayId = way?.id;
    const wayAction = way && catalog.state === 'ready' ? catalogActionAt(way.index) : undefined;
    const { onPrimaryChange } = props;
    const wayNote = way?.note;
    // While the chosen way is signing in, the other ways hold still (lab s6: the rest dimmed).
    const [wayBusy, setWayBusy] = React.useState(false);
    const publishWayPrimary = React.useCallback((primary: JourneyPanePrimary | null) => {
        setWayBusy(primary?.loading === true);
        onPrimaryChange?.(primary && wayId ? {
            ...primary,
            ...(wayNote ? { note: wayNote } : {}),
            onPress: () => {
                setChosenWayId(wayId);
                primary.onPress();
            },
        } : null);
    }, [onPrimaryChange, wayId, wayNote]);
    React.useLayoutEffect(() => {
        if (waysList && !wayAction) onPrimaryChange?.(null);
    }, [onPrimaryChange, wayAction, waysList]);
    if (waysList) {
        const wayHasDetail = wayAction?.execution.kind === 'key_entry' || wayAction?.execution.kind === 'email_password'
            || wayAction?.execution.kind === 'mtls';
        const wayTitle = way?.display.title;
        const wayFlow = wayAction && way ? (
            <HomeAuthenticationFlow
                key={way.id}
                target={target}
                actions={[wayAction]}
                emailProvision={wayAction.emailProvision}
                openChosenAction
                certificate={homeCertificate}
                transport={catalog.transport ?? undefined}
                verifiedServerFeatures={catalog.verifiedServerFeatures}
                homeLabel={label}
                returnTo="/"
                onAuthenticated={() => props.onDone(wayTitle)}
                onBack={props.onBack}
                showBackAction={false}
                onPrimaryChange={publishWayPrimary}
                primaryLabel={way.submit}
            />
        ) : null;
        return (
            <View style={styles.pane} testID="already-use-happier.pane.home-sign-in">
                {transportNotice}
                <WelcomeEntryView model={viewModel} compact={compact}
                    chosenWay={way ? { id: way.id, detail: wayHasDetail ? wayFlow : undefined } : undefined}
                    interaction={{
                        admission: wayBusy ? { ...admission, pendingActionId: way?.display.testID ?? 'way' } : admission,
                        getActionId: (index) => model.actions[index]?.id,
                        onAction: (index) => setChosenWayId(model.actions[index]?.id ?? null),
                        onNoticeAction: () => catalog.retry(),
                        certificateRepair: homeCertificateProblem?.action,
                        onSelfHosting: () => {},
                    }} />
                {/* Methods with no inline detail keep their browser wait or problem under the list. */}
                {wayHasDetail ? null : wayFlow}
            </View>
        );
    }

    return (
        <View style={styles.pane} testID="already-use-happier.pane.home-sign-in">
            {transportNotice}
            {paneBack ? (
                <HappierPressable testID="already-use-happier.another-way" accessibilityRole="button"
                    onPress={leave} style={styles.back}>
                    <Icon name="caret-left" size={ICON_SIZE.xs} color={theme.colors.text.secondary} />
                    <Text style={styles.backText}>{t('homesJourneys.anotherWay')}</Text>
                </HappierPressable>
            ) : null}
            {/* Credential writes refresh the catalog. Keep the admitted flow mounted so that refresh
                cannot cancel its completion and run the same one-tap action again on arrival. */}
            {chosen?.execution.kind === 'key_entry' ? (
                <PaneHeader title={t('setupOnboarding.authSecretKeyTitle')} lead={t('setupOnboarding.authSecretKeySubtitle')}
                    context={<HomeContextLine testID="home-sign-in-key-home" label={label} />} />
            ) : null}
            {chosen ? (
                <HomeAuthenticationFlow
                    target={target}
                    actions={[chosen]}
                    emailProvision={chosen.emailProvision}
                    openChosenAction
                    chosenCertificateSource={chosen.certificateSource}
                    transport={catalog.transport ?? undefined}
                    verifiedServerFeatures={catalog.verifiedServerFeatures}
                    homeLabel={label}
                    returnTo="/"
                    onAuthenticated={() => props.onDone()}
                    onBack={() => setChosen(null)}
                    showBackAction={false}
                />
            ) : (
                <WelcomeEntryView model={viewModel} compact={compact} waysLeading={showWays && keyAction ? [{
                    testID: 'welcome-home-key', iconName: 'key', title: homeSignInMethodTitle('key_challenge'),
                    disabled: pendingActionId !== null, onPress: () => setChosen(keyAction),
                }] : undefined} interaction={{
                    admission,
                    getActionId: (index) => model.actions[index]?.id,
                    onAction: choose,
                    onNoticeAction: () => catalog.retry(),
                    certificateRepair: homeCertificateProblem?.action,
                    onSelfHosting: () => {},
                }} />
            )}
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    pane: {
        gap: 14,
    },
    back: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s4,
        alignSelf: 'flex-start',
        minHeight: 24,
    },
    backText: {
        ...Typography.variant('meta', 'medium'),
        color: theme.colors.text.secondary,
    },
}));
