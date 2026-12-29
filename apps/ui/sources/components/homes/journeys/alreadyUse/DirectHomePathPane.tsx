import { isPrivateHttpHomeApplicationUrl } from '@happier-dev/protocol/auth/homeApplicationOriginV1';
import * as React from 'react';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { Platform, View } from 'react-native';
import { useRouter } from 'expo-router';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierField } from '@happier-dev/plugin-ui/presentation';

import { classifyPairingLink } from '@/auth/pairing/classifyPairingLink';
import { ADD_HOME_RESTORE_PATH } from '@/auth/pairing/homeQrEntryIntent';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Icon } from '@/components/ui/icons/Icon';
import type { EndpointReachabilityRemediation } from '@/components/serverReachability/remediation';
import { ServerReachabilityRemediationCard } from '@/components/settings/server/sections/ServerReachabilityRemediationCard';
import { useEndpointReachabilityRemediationController } from '@/components/settings/server/hooks/useEndpointReachabilityRemediationController';
import type { ServerProfile } from '@/sync/domains/server/serverProfiles';
import { canonicalizeServerUrl } from '@/sync/domains/server/url/serverUrlCanonical';
import type { ConnectHomeAtAddressResult } from '@/sync/ops/home/connectHomeAtAddress';
import { t } from '@/text';
import { runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { useViewportClass } from '@/utils/platform/useViewportClass';

import { StepFieldGroup, StepFieldHelp, StepFieldLabel, StepOrDivider, StepForm } from '@/components/onboarding/unauthShell/StepFormParts';
import { StepActions } from '@/components/onboarding/unauthShell/UnauthenticatedStep';
import { StepPrimaryButton } from '@/components/onboarding/unauthShell/stepBack';
import { JourneyPanePresentationContext, PaneHeader, type JourneyPanePrimary } from './journeyPaneKit';
import {
    homeAddressQuestions,
    homeConnectFailureMessage,
    resolveHomeConnectLink,
} from '../../add/homeConnectPresentation';
import { useHomeAddressConnection } from '../../add/useHomeAddressConnection';
import {
    canChooseHomeAddressCertificate,
    HomeAddressCertificateLink,
    HomeAddressCertificatePanel,
} from '../../add/HomeAddressCertificate';
import { canRetryHomeCertificateFailure, describeHomeCertificateProblem } from '../../add/homeClientCertificatePresentation';
import { resolveHomeCertificateRemedy } from '@/components/serverReachability/remediation/providers/homeCertificateReachabilityRemediation';
import type { HomeClientCertificateFailure } from '@/hooks/home/useHomeClientCertificate';
import { isAbortError } from '@/sync/http/abortError';
import { SIGN_IN_SILENT_HOME_NOTICE_MS } from '@/sync/runtime/connectivity/serverReachabilityTuning';

const LINK_LABEL_ID = 'already-use-happier-home-link-label';
const ADDRESS_LABEL_ID = 'already-use-happier-home-address-label';

type AddressState =
    | Readonly<{ kind: 'idle' }>
    | Readonly<{ kind: 'connecting' }>
    | Readonly<{
        kind: 'failed';
        message: string;
        endpoint: string;
        remediation: EndpointReachabilityRemediation | null;
        /** The Home's answer about a client certificate, when Connect reached one. */
        certificateFailure?: HomeClientCertificateFailure;
    }>;

/**
 * Path (c): a Home run without an account service. Two honest ways in, in the order people usually
 * have them: from a device already connected (its Home link, pasted, or its code through the camera
 * — both the canonical restore owner's), or by the Home's address. Connect proves the address
 * answers (`/health`) before anything is saved, then saves it through the one "add by address"
 * owner; the Home's own sign-in follows in the next pane.
 */
export function DirectHomePathPane(props: Readonly<{
    /** An address handed over from path (b), when it turned out not to be a sign-in service. */
    initialAddress?: string;
    /** The Home that answered, with the address the person connected with. */
    onHomeConnected: (profile: ServerProfile, address: string) => void | Promise<void>;
    /** A flow that continues on its own screen (the camera, a Home link): the panel closes. */
    onLeave: () => void;
    /** The address as it is typed (Settings' draft row is titled by it). */
    onAddressChange?: (address: string) => void;
    /** A host with its own footer (the Add a Home sheet) draws Connect there; the pane then draws none. */
    onPrimaryChange?: (primary: JourneyPanePrimary | null) => void;
}>) {
    const router = useRouter();
    const presentation = React.useContext(JourneyPanePresentationContext);
    const isStep = presentation === 'step';
    const isSheet = presentation === 'sheet';
    const { theme } = useUnistyles();
    const pluginTheme = usePluginUiTheme(theme);
    const phone = useViewportClass() === 'compact';
    const [link, setLink] = React.useState('');
    const [linkError, setLinkError] = React.useState<string | null>(null);
    const [address, setAddress] = React.useState(props.initialAddress ?? '');
    const [addressState, setAddressState] = React.useState<AddressState>({ kind: 'idle' });
    const { certificate, connect: connectAddress, ready } = useHomeAddressConnection({ manualCertificateAddress: address });
    const attemptRef = React.useRef<Readonly<{ controller: AbortController; address: string }> | null>(null);
    React.useEffect(() => () => attemptRef.current?.controller.abort(), []);

    const { onLeave, onHomeConnected, onAddressChange } = props;
    const changeAddress = React.useCallback((value: string) => {
        const attempt = attemptRef.current;
        if (attempt && attempt.address !== canonicalizeServerUrl(value)) {
            attemptRef.current = null;
            attempt.controller.abort();
            setAddressState({ kind: 'idle' });
        } else {
            setAddressState(current => current.kind === 'failed' ? { kind: 'idle' } : current);
        }
        setAddress(value);
        onAddressChange?.(value);
    }, [onAddressChange]);
    const leaveFor = React.useCallback((href: string, tag: string) => {
        onLeave();
        const navigation = runGuardedNavigation(() => router.push(href as never));
        if (navigation !== true) fireAndForget(navigation, { tag });
    }, [onLeave, router]);

    const openLink = React.useCallback(() => {
        const destination = resolveHomeConnectLink(classifyPairingLink(link));
        if (destination) leaveFor(destination, 'AlreadyUseHappier.homeLink');
        else setLinkError(t('homesJourneys.notAHomeLink'));
    }, [leaveFor, link]);

    const connect = React.useCallback(async (requestedAddress = address) => {
        if (!ready) return;
        attemptRef.current?.controller.abort();
        const controller = new AbortController();
        attemptRef.current = { controller, address: canonicalizeServerUrl(requestedAddress) };
        setAddressState({ kind: 'connecting' });
        // A silent address is named while the check goes on: a late answer still connects. A question means it answered.
        const silentNotice = setTimeout(() => {
            if (!controller.signal.aborted) setAddressState({
                kind: 'failed', message: t('homesJourneys.homeUnreachable'), endpoint: requestedAddress, remediation: null,
            });
        }, SIGN_IN_SILENT_HOME_NOTICE_MS);
        const questions = homeAddressQuestions(controller.signal);
        let result: ConnectHomeAtAddressResult;
        try {
            result = await connectAddress({
                serverUrl: requestedAddress,
                signal: controller.signal,
                confirmed: true,
                confirmInsecureHttp: (value) => { clearTimeout(silentNotice); return questions.confirmInsecureHttp(value); },
                confirmCanonicalUrl: (change) => { clearTimeout(silentNotice); return questions.confirmCanonicalUrl(change); },
            });
            clearTimeout(silentNotice);
            if (controller.signal.aborted) return;
            if (result.kind === 'connected') {
                await onHomeConnected(result.profile, requestedAddress);
                if (!controller.signal.aborted) setAddressState({ kind: 'idle' });
                return;
            }
        } catch (error) {
            if (controller.signal.aborted || isAbortError(error)) return;
            setAddressState({
                kind: 'failed',
                message: resolveActionExecutionErrorMessage(error, t('errors.operationFailed')),
                endpoint: requestedAddress,
                remediation: null,
            });
            return;
        } finally {
            clearTimeout(silentNotice);
            if (attemptRef.current?.controller === controller) attemptRef.current = null;
        }
        if (controller.signal.aborted) return;
        const message = homeConnectFailureMessage(result);
        if (message) {
            setAddressState({
                kind: 'failed',
                message,
                endpoint: requestedAddress,
                remediation: result.kind === 'unreachable' ? result.remediation : null,
                ...(result.kind === 'unreachable' && result.certificateFailure ? { certificateFailure: result.certificateFailure } : {}),
            });
        } else {
            setAddressState({ kind: 'idle' });
        }
    }, [address, connectAddress, onHomeConnected, ready]);

    const submitAddress = React.useCallback(() => {
        // One field takes a pairing link or an address (a step's, and the sheet's "Link or address").
        if (isStep || isSheet) {
            const destination = resolveHomeConnectLink(classifyPairingLink(address));
            if (destination) {
                leaveFor(destination, 'AlreadyUseHappier.homeLink');
                return;
            }
            if (destination === null) {
                setAddressState({ kind: 'failed', message: t('homesJourneys.notAHomeLink'), endpoint: '', remediation: null });
                return;
            }
        }
        void connect();
    }, [address, connect, isSheet, isStep, leaveFor]);

    // Plan 1: a certificate is chosen on this device for the typed address and Connect carries it. After the Home
    // answered about one, choosing it carries the press on Connect on once by itself.
    const certificateFailure = addressState.kind === 'failed' ? addressState.certificateFailure : undefined;
    const certificateProblem = describeHomeCertificateProblem(
        resolveHomeCertificateRemedy(certificateFailure, certificate.availability, certificate.locked),
    );
    const { choose: chooseCertificate } = certificate;
    // The address may be edited while the device asks for the password: carry on to the one shown then.
    const addressRef = React.useRef(address);
    addressRef.current = address;
    const resumeAfterCertificate = certificateFailure !== undefined;
    const chooseCertificateRef = React.useRef<() => void>(() => {});
    chooseCertificateRef.current = () => fireAndForget((async () => {
        const choice = await chooseCertificate();
        if (choice === 'selected' && resumeAfterCertificate) await connect(addressRef.current);
    })(), { tag: 'AlreadyUseHappier.certificate' });
    const onChooseCertificate = React.useCallback(() => chooseCertificateRef.current(), []);
    const certificatePrimary = certificateProblem?.action
        ? t(certificateProblem.action === 'replace' ? 'homesJourneys.certificate.replace'
            : Platform.OS === 'ios' ? 'homesJourneys.certificate.importCertificate' : 'homesJourneys.certificate.use')
        : null;
    const onPrimary = certificatePrimary ? onChooseCertificate : submitAddress;
    const retryCertificate = certificatePrimary && certificateFailure && canRetryHomeCertificateFailure(certificateFailure.code) ? (
        <RoundButton
            testID="already-use-happier.certificate.retry"
            size="normal"
            display="secondary"
            title={t('common.retry')}
            disabled={!ready}
            onPress={submitAddress}
        />
    ) : null;
    // A named problem has its own way out; an unclear answer keeps the phrase without claiming it is the cause.
    const certificateLink = !certificateProblem && canChooseHomeAddressCertificate(certificate)
        ? <HomeAddressCertificateLink testID="already-use-happier.certificate.use" onPress={onChooseCertificate} />
        : null;
    const certificatePanel = (
        <HomeAddressCertificatePanel certificate={certificate} onChoose={onChooseCertificate} testID="already-use-happier.certificate" />
    );

    // The sheet's footer draws Connect: publish what it shows; its press reads the latest submit.
    const { onPrimaryChange } = props;
    const submitRef = React.useRef(onPrimary);
    submitRef.current = onPrimary;
    const connecting = addressState.kind === 'connecting';
    const primaryLabel = certificatePrimary ?? t('homesJourneys.connect');
    React.useLayoutEffect(() => {
        onPrimaryChange?.({ label: primaryLabel, disabled: !ready, loading: connecting, onPress: () => submitRef.current() });
    }, [connecting, onPrimaryChange, primaryLabel, ready]);
    React.useLayoutEffect(() => (onPrimaryChange ? () => onPrimaryChange(null) : undefined), [onPrimaryChange]);

    const remediation = addressState.kind === 'failed' ? addressState.remediation : null;
    const remediationController = useEndpointReachabilityRemediationController({
        remediation,
        endpoint: addressState.kind === 'failed' ? addressState.endpoint : null,
        onRetryEndpoint: connect,
    });

    const hasLink = link.trim().length > 0;
    const transportNotice = isPrivateHttpHomeApplicationUrl(address)
        ? <StepFieldHelp>{t('errors.privateHomeHttpNotice')}</StepFieldHelp> : null;
    const failure = addressState.kind === 'failed' ? addressState.message : undefined;
    // A certificate problem says its cause and its fix; the address stays editable above its one button.
    const failureDetail = certificateProblem?.body;
    const remediationBlock = <>
        {remediation ? (
            <ServerReachabilityRemediationCard
                remediation={remediation}
                taskSnapshot={remediationController.taskSnapshot}
                onAction={remediationController.onAction}
            />
        ) : null}
        {remediationController.error ? (
            <StepFieldHelp tone="error">{remediationController.error}</StepFieldHelp>
        ) : null}
    </>;
    if (isSheet) {
        // The sheet's row (lab coherence-map-r2 home-link): one "Link or address" field, the camera at its end,
        // Happier's check under it; Connect is the sheet's primary.
        return (
            <View style={styles.sheetPane} testID="already-use-happier.pane.direct">
                <HappierField label={t('addFlows.linkOrAddressLabel')} hint={failure ? undefined : t('homesJourneys.byAddressHelp')}
                    issue={failure} theme={pluginTheme}>
                    <FieldTextInput
                        testID="already-use-happier.home-address"
                        value={address}
                        onChangeText={changeAddress}
                        accessibilityLabel={t('addFlows.linkOrAddressLabel')}
                        placeholder={t('addFlows.linkOrAddressPlaceholder')}
                        autoCapitalize="none"
                        keyboardType="url"
                        returnKeyType="go"
                        onSubmitEditing={submitAddress}
                        trailing={<IconButton testID="already-use-happier.use-camera" iconName="qr-code" variant="plain" size={20}
                            accessibilityLabel={t(phone ? 'homesJourneys.phone.scan' : 'homesJourneys.useCamera')}
                            onPress={() => leaveFor(ADD_HOME_RESTORE_PATH, 'AlreadyUseHappier.camera')} />}
                    />
                </HappierField>
                {transportNotice}
                {failureDetail ? <StepFieldHelp>{failureDetail}</StepFieldHelp> : null}
                {certificateLink}
                {certificatePanel}
                {remediationBlock}
                {retryCertificate}
            </View>
        );
    }
    return (
        <View style={styles.pane} testID="already-use-happier.pane.direct">
            {isStep && certificateProblem ? (
                // The step becomes the problem (lab Plan 1 "It needs a certificate"): its words, then its one button.
                <PaneHeader title={certificateProblem.title} lead={certificateProblem.body} />
            ) : (
                <PaneHeader
                    title={t(isStep ? 'setupOnboarding.homeAddressStep.title' : 'homesJourneys.pathDirectTitle')}
                    lead={t(isStep ? 'homesJourneys.byAddressHelp' : 'homesJourneys.directLead')}
                />
            )}
            {!isStep ? <>
                <StepFieldGroup>
                    <StepFieldLabel nativeID={LINK_LABEL_ID}>{t('homesJourneys.fromDeviceLabel')}</StepFieldLabel>
                    <View style={styles.fieldRow}>
                        <FieldTextInput
                            testID="already-use-happier.home-link"
                            value={link}
                            onChangeText={(value) => {
                                setLink(value);
                                if (linkError) setLinkError(null);
                            }}
                            accessibilityLabel={t('homesJourneys.homeLinkLabel')}
                            accessibilityLabelledBy={LINK_LABEL_ID}
                            placeholder={t('homesJourneys.homeLinkPlaceholder')}
                            autoCapitalize="none"
                            keyboardType="url"
                            returnKeyType="go"
                            onSubmitEditing={openLink}
                            error={linkError}
                            style={styles.fieldInput}
                        />
                        {hasLink ? (
                            <RoundButton
                                testID="already-use-happier.home-link-open"
                                size="normal"
                                display="secondary"
                                title={t('homesJourneys.openLink')}
                                onPress={openLink}
                            />
                        ) : (
                            <RoundButton
                                testID="already-use-happier.use-camera"
                                size="normal"
                                display="secondary"
                                title={t(phone ? 'homesJourneys.phone.scan' : 'homesJourneys.useCamera')}
                                leading={<Icon name="camera" size={14} color={theme.colors.text.secondary} />}
                                onPress={() => leaveFor(ADD_HOME_RESTORE_PATH, 'AlreadyUseHappier.camera')}
                            />
                        )}
                    </View>
                    {linkError ? null : (
                        <StepFieldHelp>{t(phone ? 'homesJourneys.phone.fromDeviceHelp' : 'homesJourneys.fromDeviceHelp')}</StepFieldHelp>
                    )}
                </StepFieldGroup>
                <StepOrDivider label={t('common.or')} />
            </> : null}
            {isStep ? (
                // A step (lab direction A "Your Home's address"): the address centred in the step's form, its one line
                // under it, then Back beside a centred Connect.
                <>
                    <StepForm>
                        <StepFieldGroup>
                            <FieldTextInput
                                testID="already-use-happier.home-address"
                                value={address}
                                onChangeText={changeAddress}
                                accessibilityLabel={t('homesJourneys.byAddressLabel')}
                                placeholder={t('homesJourneys.homeAddressPlaceholder')}
                                autoCapitalize="none"
                                keyboardType="url"
                                returnKeyType="go"
                                onSubmitEditing={submitAddress}
                                monospace
                                placeholderIsValue
                                textAlign="center"
                            />
                            {transportNotice}
                            <View style={styles.centredLine}>
                                {certificateProblem ? null : addressState.kind === 'failed' ? (
                                    <StepFieldHelp tone="error" testID="already-use-happier.home-address-error">{addressState.message}</StepFieldHelp>
                                ) : (
                                    <View style={styles.quietLine}>
                                        <StepFieldHelp>{t('setupOnboarding.homeAddressStep.pairingHelp')}</StepFieldHelp>
                                        {certificateLink ? <>
                                            <StepFieldHelp>·</StepFieldHelp>
                                            {certificateLink}
                                        </> : null}
                                    </View>
                                )}
                                {addressState.kind === 'failed' && !certificateProblem && certificateLink ? certificateLink : null}
                            </View>
                            {certificatePanel}
                            {remediation ? (
                                <ServerReachabilityRemediationCard
                                    remediation={remediation}
                                    taskSnapshot={remediationController.taskSnapshot}
                                    onAction={remediationController.onAction}
                                />
                            ) : null}
                            {remediationController.error ? (
                                <StepFieldHelp tone="error">{remediationController.error}</StepFieldHelp>
                            ) : null}
                        </StepFieldGroup>
                    </StepForm>
                    <StepActions>
                        <StepPrimaryButton
                            testID="already-use-happier.home-connect"
                            title={primaryLabel}
                            disabled={!ready}
                            loading={addressState.kind === 'connecting'}
                            onPress={onPrimary}
                        />
                        {retryCertificate}
                    </StepActions>
                </>
            ) : <StepFieldGroup>
                {!isStep ? <StepFieldLabel nativeID={ADDRESS_LABEL_ID}>{t('homesJourneys.byAddressLabel')}</StepFieldLabel> : null}
                <View style={styles.fieldRow}>
                    <FieldTextInput
                        testID="already-use-happier.home-address"
                        value={address}
                        onChangeText={changeAddress}
                        accessibilityLabel={t('homesJourneys.byAddressLabel')}
                        accessibilityLabelledBy={isStep ? undefined : ADDRESS_LABEL_ID}
                        placeholder={t('homesJourneys.homeAddressPlaceholder')}
                        autoCapitalize="none"
                        keyboardType="url"
                        returnKeyType="go"
                        onSubmitEditing={submitAddress}
                        style={styles.fieldInput}
                    />
                    <RoundButton
                        testID="already-use-happier.home-connect"
                        size="normal"
                        title={primaryLabel}
                        disabled={!ready}
                        loading={addressState.kind === 'connecting'}
                        onPress={onPrimary}
                    />
                </View>
                {transportNotice}
                {addressState.kind === 'failed' ? (
                    <StepFieldHelp tone="error" testID="already-use-happier.home-address-error">{addressState.message}</StepFieldHelp>
                ) : (
                    <StepFieldHelp>{t(isStep ? 'setupOnboarding.homeAddressStep.pairingHelp' : 'homesJourneys.byAddressHelp')}</StepFieldHelp>
                )}
                {failureDetail ? <StepFieldHelp>{failureDetail}</StepFieldHelp> : null}
                {retryCertificate}
                {certificateLink}
                {certificatePanel}
                {remediation ? (
                    <ServerReachabilityRemediationCard
                        remediation={remediation}
                        taskSnapshot={remediationController.taskSnapshot}
                        onAction={remediationController.onAction}
                    />
                ) : null}
                {remediationController.error ? (
                    <StepFieldHelp tone="error">{remediationController.error}</StepFieldHelp>
                ) : null}
            </StepFieldGroup>}
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    // The heading, then two ways in a section apart with "or" between them (StepFormParts anatomy).
    pane: {
        gap: theme.space.s24,
    },
    // A field and its action share one height (the page control), so they align on one line.
    fieldRow: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: theme.space.s8,
    },
    // The field gives way to its button at any width (a phone keeps both on screen).
    fieldInput: {
        flex: 1,
        minWidth: 0,
    },
    sheetPane: {
        gap: theme.space.s12,
    },
    // A step's line under its centred field sits on the column's axis too.
    centredLine: {
        alignItems: 'center',
        gap: theme.space.s4,
    },
    // A quiet line and the certificate phrase it ends (lab "A pairing link works too · Use a client certificate").
    quietLine: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'baseline',
        justifyContent: 'center',
        columnGap: theme.space.s6,
    },
}));
