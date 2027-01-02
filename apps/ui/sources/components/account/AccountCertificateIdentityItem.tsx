import * as React from 'react';
import { useRouter } from 'expo-router';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { identityAdministrationFailureMessage } from '@/components/settings/identity/identityAdministrationFailure';
import { ACCOUNT_SECURITY_SETTINGS } from '@/components/settings/account/accountSecuritySettings';
import { buildSettingHref } from '@/components/settings/catalog/settingDeclarations';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { homeCollectionHref } from '@/components/settings/server/collection/homeCollectionModel';
import { teamAuthenticationPath } from '@/components/settings/teams/teamsRoutes';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { SetupSteps } from '@/components/ui/setupBlocks/SetupSteps';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemRowActions } from '@/components/ui/lists/ItemRowActions';
import type { ItemAction } from '@/components/ui/lists/itemActions';
import { resolveHomeClientCertificateControlNative } from '@/sync/runtime/homeClientCertificates/runtime';
import type { AuthProvider } from '@/auth/providers/types';
import { t } from '@/text';
import { showAnotherSignInWay, type AnotherSignInWays } from './showAnotherSignInWay';
import {
    useAccountCertificateIdentity,
    type AccountCertificateIdentityInput,
    type AccountCertificateIdentityState,
} from './useAccountCertificateIdentity';

export type AccountCertificateIdentityItemProps = AccountCertificateIdentityInput & Readonly<{
    displayName: string;
    /** The Team that requires this certificate, when it is one: its sign-in page is the way out. */
    managedTeamAddress?: Readonly<{ serverId: string; teamId: string }> | undefined;
    /** What this Home offers as a further way to sign in; null while nothing can be said about that. */
    anotherWays: AnotherSignInWays | null;
    connectProvider: (provider: AuthProvider) => void;
    connectingProvider: boolean;
}>;

/** Why the last way to sign in stays: add another one, turn encryption on, or this Home has none to add. */
function lastLoginMethodMessage(ways: AnotherSignInWays | null): string {
    if (!ways || ways.password || ways.providers.length > 0) return t('settingsAccount.certificateLastLoginMethod');
    return ways.recoveryKeyInstead
        ? t('settingsAccount.certificateOnlyWayUntilEncrypted')
        : t('settingsAccount.certificateOnlyWayOffered');
}

function failureMessage(
    { code, gatewayUrl }: NonNullable<AccountCertificateIdentityState['failure']>,
    ways: AnotherSignInWays | null,
): string {
    if (gatewayUrl) return t('homesJourneys.certificate.gatewayElsewhere', { address: gatewayUrl });
    switch (code) {
        case 'identity_unavailable': return t('settingsAccount.certificateElsewhereSummary');
        case 'window_closed': return t('settingsAccount.certificateWindowClosed');
        case 'check_expired': return t('settingsAccount.certificateCheckExpired');
        case 'return_refused': return t('settingsAccount.certificateReturnRefused');
        case 'last_login_method': return lastLoginMethodMessage(ways);
        case 'destination_unavailable': return t('settingsAccount.connectionNotOffered');
        case 'certificate_required': return t('welcome.certificateRequiredBody');
        default: return identityAdministrationFailureMessage(code);
    }
}

/**
 * "Connected to another account" (Plan 2 AS4, lab as3 taken): what to do, one numbered step at a time, under the row
 * that says nothing was changed.
 */
function CertificateElsewhereSteps() {
    const steps = React.useMemo(() => [
        { key: 'sign-in', title: t('settingsAccount.certificateElsewhereStepSignIn'), detail: t('settingsAccount.certificateElsewhereRecovery') },
        { key: 'disconnect', title: t('settingsAccount.certificateElsewhereStepDisconnect') },
        { key: 'return', title: t('settingsAccount.certificateElsewhereStepReturn') },
        { key: 'connect', title: t('settingsAccount.certificateElsewhereStepConnect') },
    ], []);
    return <SetupSteps steps={steps} plain testID="settings-account-identity-mtls-elsewhere" />;
}

/** Why a linked certificate can't be disconnected now, as the row says it; null when it can. */
function certificateDisconnectBlockedReason(
    management: AccountCertificateIdentityInput['management'],
    reason: AccountCertificateIdentityState['disconnectReason'],
    ways: AnotherSignInWays | null,
): string | null {
    switch (reason) {
        case 'last_login_method':
            return lastLoginMethodMessage(ways);
        case 'required_by_team':
            return t('teams.groups.managedBy', {
                source: management?.requiredByTeams.map((team) => team.name).join(', ')
                    || (management?.managedBy?.kind === 'team' ? management.managedBy.team.name : t('identityAdministration.providerOwnerHome')),
            });
        case 'management_unavailable':
            return t('settingsAccount.certificateManagementUnavailable');
        default:
            return null;
    }
}

export function AccountCertificateIdentityItem(props: AccountCertificateIdentityItemProps) {
    const state = useAccountCertificateIdentity(props);
    const { theme } = useUnistyles();
    const router = useRouter();
    // The certificate's own mark, as on its card and on the Home's Certificate row.
    const icon = <Icon name="seal-check" color={theme.colors.text.secondary} />;

    // Account → Security, Certificate (Plan 2 AS1–AS5, lab certificate-final-1220 as1/as5): Connect while
    // unlinked; once linked, a quiet "Connected" with Replace and Disconnect from account in its menu, and any
    // reason it can't be disconnected written on the row itself, not only in the menu.
    const busy = state.pending !== null;
    const actionsReady = state.ready;
    const failure = state.failure ? failureMessage(state.failure, props.anotherWays) : null;
    const homeId = props.scope?.serverId;
    if (state.status === 'unlinked') {
        return (
            <Item
                title={props.displayName}
                subtitle={failure ?? (state.canConnect
                    ? t('settingsAccount.certificateConnectHint')
                    : t('settingsAccount.connectionNotOffered'))}
                subtitleLines={0}
                bottomElement={state.failure?.code === 'identity_unavailable' ? <CertificateElsewhereSteps /> : undefined}
                bottomElementInset="text"
                mode="info"
                showChevron={false}
                icon={icon}
                rightElementOutsidePressable
                rightElement={!state.canConnect ? undefined : (
                    <RoundButton
                        testID="settings-account-identity-mtls-connect"
                        size="small"
                        display="secondary"
                        title={t('settingsAccount.connect')}
                        accessibilityLabel={t('friends.providerGate.connect', { provider: props.displayName })}
                        onPress={state.connect}
                        disabled={busy || !actionsReady}
                        loading={state.pending === 'connect'}
                    />
                )}
            />
        );
    }
    const blockedReason = certificateDisconnectBlockedReason(props.management, state.disconnectReason, props.anotherWays);
    const canOpenDeviceCertificate = resolveHomeClientCertificateControlNative() !== null;
    const certificateMenu: ItemAction[] = [
        {
            id: 'replace',
            title: t('settingsAccount.replaceCertificate'),
            icon: 'arrows-clockwise',
            disabled: !state.canReplace || !actionsReady,
            onPress: state.replace,
        },
        {
            id: 'disconnect',
            title: t('settingsAccount.disconnectCertificate'),
            icon: 'trash',
            destructive: true,
            disabled: !state.canDisconnect || !actionsReady,
            // Why it can't go now reads in the menu itself, not only on the row.
            ...(blockedReason ? { subtitle: blockedReason } : {}),
            onPress: state.disconnect,
        },
        // Replacing or removing the certificate this device holds is the Home's "This device" section, not an
        // Account change: navigation, so it closes the menu. Only a device that can hold one has that section.
        ...(canOpenDeviceCertificate && homeId ? [{
            id: 'device',
            title: t('settingsAccount.certificateOnThisDevice'),
            icon: 'device-mobile' as const,
            onPress: () => router.push(homeCollectionHref(homeId) as never),
        }] : []),
    ];
    // AS5: the reason stands on its own line under "Connected", with its way out where one exists: Add another way for
    // the last way in when this Home offers one, the Team for a Team requirement. A temporary management failure has none.
    const teamAddress = state.disconnectReason === 'required_by_team' ? props.managedTeamAddress ?? null : null;
    const ways = state.disconnectReason === 'last_login_method' && !busy ? props.anotherWays : null;
    const openPassword = () => router.push(buildSettingHref(SETTINGS_ROUTES.accountSecurity, ACCOUNT_SECURITY_SETTINGS.settings.password) as never);
    const status = state.pending === 'replace'
        ? t('settingsAccount.certificateReplacing')
        : t('settingsAccount.certificateConnected');
    const lines = [status, teamAddress ? null : blockedReason, failure === blockedReason ? null : failure].filter(Boolean);
    const menu = (
        <ItemRowActions
            title={props.displayName}
            actions={certificateMenu}
            overflowOnly
            overflowTriggerTestID="settings-account-identity-mtls-options"
            overflowTriggerAccessibilityLabel={t('settingsAccount.certificateOptions')}
        />
    );
    return (
        <Item
            title={props.displayName}
            subtitle={lines.join('\n')}
            subtitleLines={0}
            subtitleTestID="settings-account-identity-mtls-status"
            mode="info"
            showChevron={false}
            icon={icon}
            loading={busy}
            bottomElement={teamAddress && blockedReason ? (
                <TextLinkButton
                    testID="settings-account-identity-mtls-team"
                    label={blockedReason}
                    size="meta"
                    tone="strong"
                    onPress={() => router.push(teamAuthenticationPath(teamAddress) as never)}
                />
            ) : state.failure?.code === 'identity_unavailable' ? <CertificateElsewhereSteps /> : undefined}
            bottomElementInset="text"
            rightElementOutsidePressable
            rightElement={busy ? undefined : ways && (ways.password || ways.providers.length > 0) ? (
                <View style={styles.actions}>
                    <RoundButton
                        testID="settings-account-identity-mtls-add-another-way"
                        size="small"
                        display="secondary"
                        title={t('settingsAccount.certificateAddAnotherWay')}
                        loading={props.connectingProvider}
                        onPress={() => ways.providers.length === 0 ? openPassword()
                            : showAnotherSignInWay({ ways, onPassword: openPassword, onProvider: props.connectProvider })}
                    />
                    {menu}
                </View>
            ) : menu}
        />
    );
}

const styles = StyleSheet.create((theme) => ({
    actions: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
    },
}));
