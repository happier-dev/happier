import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierField } from '@happier-dev/plugin-ui/presentation';

import { useAccountServiceSelection } from '@/components/account/auth/useAccountServiceSelection';
import { readAccountServiceName } from '@/components/account/auth/accountServiceDisplayName';
import { AccountServiceMark } from '@/components/settings/account/AccountServiceMark';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { OrganizationPolicyFieldNotice, readOrganizationPolicyFieldState } from '@/components/organizationPolicy/OrganizationPolicyFieldNotice';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { formatAccountServiceHost } from '@/sync/domains/accountDirectory/accountDirectoryEndpoint';
import {
    applyCheckedAccountServiceEndpoint,
    checkAccountServiceEndpoint,
    type CheckAccountServiceEndpointResult,
} from '@/sync/ops/accountDirectory/selectAccountServiceEndpoint';
import { t } from '@/text';

import { StepFieldHelp, StepFieldLabel } from '@/components/onboarding/unauthShell/StepFormParts';
import { JourneyPanePresentationContext, PaneConfirmed, PaneHeader, PaneIdentityRow, type JourneyPanePrimary } from './journeyPaneKit';

type Verified = Extract<CheckAccountServiceEndpointResult, { kind: 'verified' }>;

const ADDRESS_LABEL_ID = 'already-use-happier-service-address-label';

/**
 * Path (b): a sign-in service someone runs themselves, by its address. Check reads what it offers
 * before anything is saved (the chooser's own `checkAccountServiceEndpoint`); only "Sign in with …"
 * makes it this device's service, and the panel continues on path (a) with its methods. An address
 * the check identifies as a Home (`home_endpoint`) hands over to path (c) with the Home's own address
 * filled in, instead of stopping at an error; anything else it cannot classify stays an error.
 */
export function OtherServicePathPane(props: Readonly<{
    initialAddress?: string;
    onUseService: () => void;
    onConnectAsHome: (address: string) => void;
    /**
     * A host with its own footer (the Add a Home sheet) draws this path's one primary there: Check, then Use the
     * service it found, or Connect as a Home when the address is a Home. The pane then draws no button of its own.
     */
    onPrimaryChange?: (primary: JourneyPanePrimary | null) => void;
}>) {
    const isSheet = React.useContext(JourneyPanePresentationContext) === 'sheet';
    const { theme } = useUnistyles();
    const pluginTheme = usePluginUiTheme(theme);
    const [address, setAddress] = React.useState(props.initialAddress ?? '');
    const policy = readOrganizationPolicyFieldState('accountService');
    const [verified, setVerified] = React.useState<Verified | null>(null);
    // A Home at this address (it answered with a Home identity but offers no account sign-in).
    const [homeAddress, setHomeAddress] = React.useState<string | null>(null);
    const [using, setUsing] = React.useState(false);
    const selection = useAccountServiceSelection(checkAccountServiceEndpoint);
    const checking = selection.pendingUrl !== null;

    const check = React.useCallback(async () => {
        setVerified(null);
        setHomeAddress(null);
        const outcome = await selection.submit(address);
        if (!outcome) return;
        if (outcome.kind === 'verified') setVerified(outcome);
        else if (outcome.kind === 'home_endpoint') setHomeAddress(outcome.homeUrl);
    }, [address, selection.submit]);

    // The service's name from its one owner; the unnamed Home in focus reads "This Home" as a title and "this Home"
    // in the sentence on the primary.
    const verifiedService = verified ? readAccountServiceName({
        url: verified.endpoint.url,
        serverIdentityId: verified.endpoint.serverIdentityId,
        savedName: verified.endpoint.displayName,
        advertisedName: verified.discovery.accountServiceDisplayName,
    }) : null;
    const verifiedName = !verified ? null
        : verifiedService?.kind === 'named' ? verifiedService.name
            : verifiedService?.kind === 'this_home' ? t('settingsAccount.thisHomeTitle')
                : formatAccountServiceHost(verified.endpoint.url);
    const useLabel = verifiedService?.kind === 'this_home' ? t('homesJourneys.useThisHome')
        : t('homesJourneys.useThisService', { service: verifiedName ?? '' });

    const use = React.useCallback(async () => {
        if (!verified || using) return;
        setUsing(true);
        try {
            await applyCheckedAccountServiceEndpoint(verified);
            props.onUseService();
        } finally {
            setUsing(false);
        }
    }, [props.onUseService, using, verified]);

    // The one next step, whichever control draws it: the footer in the sheet, the buttons below otherwise.
    const { onConnectAsHome, onPrimaryChange } = props;
    const primary: JourneyPanePrimary = verified && verifiedName
        ? { label: useLabel, disabled: policy.disabled, loading: using, onPress: use }
        : homeAddress
            ? { label: t('homesJourneys.connectAsHome'), onPress: () => onConnectAsHome(homeAddress) }
            : { label: t('settingsAccount.accountServiceCheck'), disabled: policy.disabled, loading: checking, onPress: check };
    const primaryRef = React.useRef(primary);
    primaryRef.current = primary;
    const { label: primaryLabel, disabled: primaryDisabled, loading: primaryLoading } = primary;
    React.useLayoutEffect(() => {
        onPrimaryChange?.({ label: primaryLabel, disabled: primaryDisabled, loading: primaryLoading, onPress: () => primaryRef.current.onPress() });
    }, [onPrimaryChange, primaryDisabled, primaryLabel, primaryLoading]);
    React.useLayoutEffect(() => (onPrimaryChange ? () => onPrimaryChange(null) : undefined), [onPrimaryChange]);

    const changeAddress = (value: string) => {
        selection.cancel();
        setAddress(value);
        setVerified(null);
        setHomeAddress(null);
        if (selection.error) selection.clearError();
    };

    if (isSheet && onPrimaryChange) {
        // The sheet's row (lab coherence-map-r2): the address field on the shared field part, what the check found
        // under it, and the next step in the footer. Return takes that same step.
        return (
            <View style={styles.sheetPane} testID="already-use-happier.pane.other-service">
                <OrganizationPolicyFieldNotice field="accountService" />
                <HappierField
                    label={t('homesJourneys.serviceAddressLabel')}
                    hint={selection.error ? undefined : homeAddress ? t('homesJourneys.addressIsNotAService')
                        : verified ? undefined : t('settingsAccount.accountServiceChooserAddressHelp')}
                    issue={selection.error ?? undefined}
                    theme={pluginTheme}
                >
                    <FieldTextInput
                        testID="already-use-happier.service-address"
                        editable={!policy.disabled}
                        accessibilityHint={policy.accessibilityHint}
                        value={address}
                        onChangeText={changeAddress}
                        accessibilityLabel={t('homesJourneys.serviceAddressLabel')}
                        placeholder={t('common.urlPlaceholder')}
                        keyboardType="url"
                        autoCapitalize="none"
                        returnKeyType="go"
                        onSubmitEditing={policy.disabled ? undefined : () => { void primaryRef.current.onPress(); }}
                    />
                </HappierField>
                {verified && verifiedName ? (
                    <PaneIdentityRow
                        testID="already-use-happier.service-found"
                        mark={<AccountServiceMark url={verified.endpoint.url} size={24} fallback="cloud" />}
                        title={verifiedName}
                        subtitle={formatAccountServiceHost(verified.endpoint.url)}
                        trailing={<PaneConfirmed label={t('homesJourneys.serviceFound')} />}
                    />
                ) : null}
            </View>
        );
    }

    return (
        <View style={styles.pane} testID="already-use-happier.pane.other-service">
            <OrganizationPolicyFieldNotice field="accountService" />
            <PaneHeader title={t('homesJourneys.pathOtherServiceTitle')} lead={t('homesJourneys.otherServiceLead')} />
            <View style={styles.field}>
                <StepFieldLabel nativeID={ADDRESS_LABEL_ID}>{t('homesJourneys.serviceAddressLabel')}</StepFieldLabel>
                <View style={styles.fieldRow}>
                    <FieldTextInput
                        testID="already-use-happier.service-address"
                        editable={!policy.disabled}
                        accessibilityHint={policy.accessibilityHint}
                        value={address}
                        onChangeText={changeAddress}
                        accessibilityLabel={t('homesJourneys.serviceAddressLabel')}
                        accessibilityLabelledBy={ADDRESS_LABEL_ID}
                        placeholder={t('common.urlPlaceholder')}
                        keyboardType="url"
                        autoCapitalize="none"
                        returnKeyType="go"
                        onSubmitEditing={policy.disabled ? undefined : () => { void check(); }}
                        style={styles.fieldInput}
                    />
                    <RoundButton
                        testID="already-use-happier.service-check"
                        disabled={policy.disabled}
                        size="small"
                        display="secondary"
                        title={t('settingsAccount.accountServiceCheck')}
                        loading={checking}
                        onPress={() => { void check(); }}
                    />
                </View>
            </View>
            {verified && verifiedName ? (
                <>
                    <PaneIdentityRow
                        testID="already-use-happier.service-found"
                        mark={<AccountServiceMark url={verified.endpoint.url} size={24} fallback="cloud" />}
                        title={verifiedName}
                        subtitle={formatAccountServiceHost(verified.endpoint.url)}
                        trailing={<PaneConfirmed label={t('homesJourneys.serviceFound')} />}
                    />
                    <View style={styles.actions}>
                        <RoundButton
                            testID="already-use-happier.service-use"
                            disabled={policy.disabled}
                            size="small"
                            title={useLabel}
                            loading={using}
                            onPress={() => { void use(); }}
                        />
                    </View>
                </>
            ) : homeAddress ? (
                <View style={styles.handoff}>
                    <StepFieldHelp testID="already-use-happier.service-not-a-service">{t('homesJourneys.addressIsNotAService')}</StepFieldHelp>
                    <View style={styles.actions}>
                        <RoundButton
                            testID="already-use-happier.connect-as-home"
                            size="small"
                            display="secondary"
                            title={t('homesJourneys.connectAsHome')}
                            onPress={() => props.onConnectAsHome(homeAddress)}
                        />
                    </View>
                </View>
            ) : selection.error ? (
                <StepFieldHelp tone="error" testID="already-use-happier.service-error">{selection.error}</StepFieldHelp>
            ) : (
                <StepFieldHelp>{t('settingsAccount.accountServiceChooserAddressHelp')}</StepFieldHelp>
            )}
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    pane: {
        gap: 14,
    },
    // As Direct's sheet row: the field, then what the check found, a group apart.
    sheetPane: {
        gap: theme.space.s12,
    },
    field: {
        gap: 6,
    },
    fieldRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
    },
    // The field gives way to its button at any width (a phone keeps both on screen).
    fieldInput: {
        flex: 1,
        minWidth: 0,
    },
    handoff: {
        gap: 10,
    },
    actions: {
        flexDirection: 'row',
    },
}));
